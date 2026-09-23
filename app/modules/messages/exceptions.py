"""Domain exceptions for the messages module."""


class MessageError(Exception):
    """Base exception for message domain errors."""


class MessageValidationError(MessageError):
    """Raised when a message command violates domain constraints."""


class ChannelStreamFencedError(MessageError):
    """Raised when attempting to write to a deleted or fenced channel stream."""


class SequenceAllocationError(MessageError):
    """Raised when sequence allocation fails due to concurrent modifications."""


class ChannelDeletionContractError(MessageError):
    """Raised when incoming channel deletion metadata violates the business contract."""
